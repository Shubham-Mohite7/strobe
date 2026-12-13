module tb;
  reg a, b, cin;
  wire s, cout;
  integer i, errors;

  std_FullAdder dut (
    .A(a), .B(b), .Cin(cin),
    .S(s), .Cout(cout)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 8; i = i + 1) begin
      {a, b, cin} = i[2:0];
      #1;
      if ({cout, s} !== a + b + cin) begin
        errors = errors + 1;
        $display("FAIL: A=%b B=%b Cin=%b expected %b, got %b%b", a, b, cin, a + b + cin, cout, s);
      end
    end
    if (errors == 0) $display("PASS: all 8 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
