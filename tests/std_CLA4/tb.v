module tb;
  reg [3:0] p, g;
  reg cin;
  wire c1, c2, c3, c4;
  reg exp_c1, exp_c2, exp_c3, exp_c4;
  integer i, j, k, errors;

  std_CLA4 dut (
    .P0(p[0]), .P1(p[1]), .P2(p[2]), .P3(p[3]),
    .G0(g[0]), .G1(g[1]), .G2(g[2]), .G3(g[3]),
    .Cin(cin),
    .C1(c1), .C2(c2), .C3(c3), .C4(c4)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 16; i = i + 1) begin
      for (j = 0; j < 16; j = j + 1) begin
        for (k = 0; k < 2; k = k + 1) begin
          p = i[3:0];
          g = j[3:0];
          cin = k[0];
          #1;
          exp_c1 = g[0] | (p[0] & cin);
          exp_c2 = g[1] | (p[1] & exp_c1);
          exp_c3 = g[2] | (p[2] & exp_c2);
          exp_c4 = g[3] | (p[3] & exp_c3);
          if ({c4, c3, c2, c1} !== {exp_c4, exp_c3, exp_c2, exp_c1}) begin
            errors = errors + 1;
            $display("FAIL: P=%b G=%b Cin=%b expected C=%b%b%b%b, got C=%b%b%b%b",
                     p, g, cin, exp_c4, exp_c3, exp_c2, exp_c1, c4, c3, c2, c1);
          end
        end
      end
    end
    if (errors == 0) $display("PASS: all 512 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
