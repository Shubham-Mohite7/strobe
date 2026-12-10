module tb;
  reg d, s;
  wire i0, i1;
  integer i, errors;

  std_DeMux1to2 dut (
    .D(d), .S(s), .I0(i0), .I1(i1)
  );

  initial begin
    errors = 0;
    for (i = 0; i < 4; i = i + 1) begin
      {d, s} = i[1:0];
      #1;
      if ({i0, i1} !== {d & ~s, d & s}) begin
        errors = errors + 1;
        $display("FAIL: D=%b S=%b expected I0=%b I1=%b, got I0=%b I1=%b",
          d, s, d & ~s, d & s, i0, i1);
      end
    end
    if (errors == 0) $display("PASS: all 4 cases");
    else $fatal(1, "%0d failures", errors);
    $finish;
  end
endmodule
